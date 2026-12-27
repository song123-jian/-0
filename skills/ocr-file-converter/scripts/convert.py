"""Local extraction/OCR and document conversion with per-file evidence."""

from __future__ import annotations

import argparse
from collections import Counter
import csv
from datetime import datetime, timezone
import hashlib
import io
import json
import math
import os
from pathlib import Path
import re
import shutil
import statistics
import subprocess
import sys
import uuid


SCRIPT_DIR = Path(__file__).resolve().parent
OFFICE_SCRIPT = SCRIPT_DIR.parents[1] / "file-to-doc" / "scripts" / "office.ps1"
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".webp"}
WORD_EXTENSIONS = {".doc", ".docx", ".rtf", ".odt", ".html", ".htm"}
TEXT_EXTENSIONS = {".txt", ".md", ".csv", ".tsv"}
SUPPORTED = IMAGE_EXTENSIONS | WORD_EXTENSIONS | TEXT_EXTENSIONS | {".pdf", ".xlsx"}
IGNORED_DIRS = {".git", "node_modules", ".conversion-evidence", ".conversion-temp", "__pycache__"}
OLE_SIGNATURE = bytes.fromhex("d0cf11e0a1b11ae1")


def dump_json(path, value):
    Path(path).write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")


def digest(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def publish_unique(staged, path):
    path = Path(path)
    candidate = path
    number = 1
    while True:
        try:
            destination = candidate.open("xb")
        except FileExistsError:
            candidate = path.with_name(f"{path.stem}-{number}{path.suffix}")
            number += 1
            continue
        try:
            with destination, Path(staged).open("rb") as source:
                shutil.copyfileobj(source, destination)
            if digest(candidate) != digest(staged):
                raise RuntimeError("Published output hash differs from the validated staged file.")
        except BaseException:
            candidate.unlink(missing_ok=True)
            raise
        return candidate


def powershell():
    if os.name != "nt":
        raise RuntimeError("This operation requires Windows and local Microsoft Word or Windows OCR.")
    path = Path(os.environ.get("SystemRoot", "C:/Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    if not path.is_file():
        raise RuntimeError("Windows PowerShell 5.1 is unavailable.")
    return str(path)


def run_external(command, timeout, pid_file=None):
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        stdout, stderr = process.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        # The Office helper records only a newly created, task-owned Word PID.
        if pid_file and Path(pid_file).is_file() and os.name == "nt":
            ownership = json.loads(Path(pid_file).read_text(encoding="utf-8"))
            owned_pid = ownership.get("pid")
            start_ticks = ownership.get("start_ticks", "")
            if isinstance(owned_pid, int) and str(start_ticks).isdigit():
                subprocess.run(
                    [powershell(), "-NoProfile", "-NonInteractive", "-Command",
                     f"$p=Get-Process -Id {owned_pid} -ErrorAction SilentlyContinue; "
                     f"if($p -and $p.ProcessName -eq 'WINWORD' -and $p.StartTime.Ticks.ToString() -eq '{start_ticks}')"
                     "{Stop-Process -Id $p.Id -Force}"],
                    capture_output=True, timeout=15, check=False,
                )
        process.kill()
        process.communicate()
        raise RuntimeError(f"Operation timed out after {timeout:g} seconds; no success was recorded.")
    if process.returncode:
        error = stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"External operation failed ({process.returncode}): {error[-1200:]}")
    return stdout


def office_convert(source, output, target, evidence, timeout):
    if not OFFICE_SCRIPT.is_file():
        raise RuntimeError("The paired file-to-doc/scripts/office.ps1 helper is missing.")
    job_dir = evidence / ("word-" + uuid.uuid4().hex[:8])
    job_dir.mkdir()
    request = {
        "input": str(source.resolve()), "output": str(output.resolve()), "format": target,
        "preview": str(job_dir / "preview.pdf"), "result": str(job_dir / "result.json"),
        "pid_file": str(job_dir / "word.pid"),
        "timeout": timeout,
    }
    request_path = job_dir / "request.json"
    dump_json(request_path, request)
    try:
        run_external([powershell(), "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                      "-File", str(OFFICE_SCRIPT), "-RequestPath", str(request_path)],
                     timeout, request["pid_file"])
    except RuntimeError as error:
        result_path = Path(request["result"])
        if result_path.is_file():
            raise RuntimeError(json.loads(result_path.read_text(encoding="utf-8")).get("error", str(error))) from error
        raise
    result = json.loads(Path(request["result"]).read_text(encoding="utf-8"))
    if result.get("status") != "passed":
        raise RuntimeError(result.get("error", "Office validation failed."))
    if target == "doc":
        with output.open("rb") as stream:
            if stream.read(8) != OLE_SIGNATURE or result["save_format"] != 0:
                raise RuntimeError("Output is not a genuine Word 97-2003 document.")
    elif target == "docx":
        from docx import Document
        Document(output)
    elif target == "pdf":
        from pypdf import PdfReader
        if len(PdfReader(output).pages) != result["source_pages"]:
            raise RuntimeError("Word PDF export page count changed unexpectedly.")
    preview = Path(result.get("preview", output if target == "pdf" else ""))
    if preview.is_file():
        result["rendered_pages"] = render_pdf(preview, job_dir)
    result["audit"] = request["result"]
    return result


def render_pdf(source, directory):
    import pypdfium2 as pdfium
    pdf = pdfium.PdfDocument(str(source))
    paths = []
    try:
        for number in range(len(pdf)):
            page = pdf[number]
            bitmap = page.render(scale=1.8)
            try:
                path = directory / f"page-{number + 1}.png"
                bitmap.to_pil().save(path)
                paths.append(str(path))
            finally:
                bitmap.close()
                page.close()
    finally:
        pdf.close()
    return paths


def prepare_image(image, directory, number, rotation):
    from PIL import Image, ImageOps
    image = ImageOps.exif_transpose(image).convert("RGB")
    if rotation:
        image = image.rotate(-rotation, expand=True)
    original = directory / f"source-{number}.png"
    image.save(original)
    working = ImageOps.autocontrast(ImageOps.grayscale(image))
    if max(working.size) > 5000:
        ratio = 5000 / max(working.size)
        working = working.resize((round(working.width * ratio), round(working.height * ratio)), Image.Resampling.LANCZOS)
    ocr_path = directory / f"ocr-{number}.png"
    working.save(ocr_path)
    return original, ocr_path, image.size, working.size


def recognize(image_path, args, directory, number):
    engine = args.engine
    if engine == "auto":
        engine = "windows" if os.name == "nt" else "tesseract"
    if engine == "windows":
        request_path = directory / f"ocr-request-{number}.json"
        result_path = directory / f"ocr-result-{number}.json"
        dump_json(request_path, {"image": str(image_path), "result": str(result_path), "language": args.language})
        try:
            run_external([powershell(), "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                          "-File", str(SCRIPT_DIR / "windows_ocr.ps1"), "-RequestPath", str(request_path)], args.timeout)
        except RuntimeError as error:
            if result_path.is_file():
                raise RuntimeError(json.loads(result_path.read_text(encoding="utf-8")).get("error", str(error))) from error
            raise
        result = json.loads(result_path.read_text(encoding="utf-8"))
        if result.get("status") != "recognized":
            raise RuntimeError(result.get("error", "Windows OCR failed."))
    else:
        executable = shutil.which("tesseract")
        if not executable:
            raise RuntimeError("Tesseract is not installed; no OCR was performed.")
        language = args.language or "eng"
        command = [executable, str(image_path), "stdout", "-l", language, "tsv"]
        rows = csv.DictReader(io.StringIO(run_external(command, args.timeout).decode("utf-8")), delimiter="\t")
        groups = {}
        from PIL import Image
        with Image.open(image_path) as image:
            width, height = image.size
        for row in rows:
            if row["level"] != "5" or not row["text"].strip():
                continue
            key = (row["block_num"], row["par_num"], row["line_num"])
            groups.setdefault(key, []).append({
                "text": row["text"], "x": int(row["left"]), "y": int(row["top"]),
                "width": int(row["width"]), "height": int(row["height"]), "confidence": float(row["conf"]),
            })
        lines = [{"text": " ".join(w["text"] for w in words), "words": words} for words in groups.values()]
        result = {"status": "recognized", "engine": "tesseract", "language": language,
                  "text": "\n".join(line["text"] for line in lines), "lines": lines, "width": width, "height": height}
        dump_json(directory / f"ocr-result-{number}.json", result)
    if not result.get("text", "").strip():
        raise RuntimeError("OCR returned no text; the page has not been successfully recognized.")
    return result


def ocr_page(image, args, directory, number, physical_size=None):
    original, ocr_path, image_size, working_size = prepare_image(image, directory, number, args.rotation)
    result = recognize(ocr_path, args, directory, number)
    width, height = physical_size or (image_size[0] * 72 / 300, image_size[1] * 72 / 300)
    if args.rotation in (90, 270) and physical_size:
        width, height = height, width
    scale_x, scale_y = width / working_size[0], height / working_size[1]
    lines = []
    words = []
    for line in result["lines"]:
        current = []
        for word in line["words"]:
            item = {"text": word["text"], "x": word["x"] * scale_x, "y": word["y"] * scale_y,
                    "width": word["width"] * scale_x, "height": word["height"] * scale_y,
                    "confidence": word.get("confidence")}
            words.append(item)
            current.append(item)
        if current:
            lines.append({"text": line["text"], "x0": min(w["x"] for w in current),
                          "top": min(w["y"] for w in current),
                          "bottom": max(w["y"] + w["height"] for w in current), "words": current})
    lines = geometric_lines(words)
    tables = scan_grid_tables(original, words, width, height) or infer_tables(words, width)
    return {"number": number, "width": width, "height": height, "text": "\n".join(line["text"] for line in lines),
            "lines": lines, "words": words, "tables": tables, "images": [], "method": "ocr",
            "engine": result["engine"], "language": result.get("language"), "confidence": result.get("confidence"),
            "image": str(original), "rotation": args.rotation, "ocr_evidence": str(directory / f"ocr-result-{number}.json")}


def join_words(words):
    output = ""
    previous = None
    for word in sorted(words, key=lambda w: w["x"]):
        if previous:
            gap = word["x"] - previous["x"] - previous["width"]
            cjk = re.search(r"[\u3400-\u9fff]$", output) and re.match(r"[\u3400-\u9fff]", word["text"])
            if not cjk and gap > max(previous["height"], word["height"]) * .25:
                output += " "
        output += word["text"]
        previous = word
    return output


def geometric_lines(words):
    groups = []
    normal_height = statistics.median([w["height"] for w in words if w["height"] >= 3] or [6])
    for word in sorted(words, key=lambda w: (w["y"], w["x"])):
        center = word["y"] + word["height"] / 2
        group = next((g for g in groups if abs(g["center"] - center) < max(3, normal_height * .6)), None)
        if group is None:
            group = {"center": center, "words": []}
            groups.append(group)
        group["words"].append(word)
    return [{"text": join_words(g["words"]), "words": g["words"],
             "x0": min(w["x"] for w in g["words"]), "x1": max(w["x"] + w["width"] for w in g["words"]),
             "top": min(w["y"] for w in g["words"]), "bottom": max(w["y"] + w["height"] for w in g["words"])}
            for g in sorted(groups, key=lambda g: g["center"])]


def scan_grid_tables(image_path, words, page_width, page_height):
    from PIL import Image, ImageOps
    with Image.open(image_path) as source:
        image = ImageOps.grayscale(source)
        if max(image.size) > 1800:
            ratio = 1800 / max(image.size)
            image = image.resize((round(image.width * ratio), round(image.height * ratio)))
    pixels = image.load()
    horizontal = []
    minimum_run = max(80, image.width // 5)
    for y in range(image.height):
        start = None
        last_dark = None
        for x in range(image.width + 3):
            dark = x < image.width and pixels[x, y] < 190
            if dark:
                if start is None:
                    start = x
                last_dark = x
            elif start is not None and x - last_dark > 2:
                if last_dark - start >= minimum_run:
                    horizontal.append((start, last_dark, y))
                start = None
    groups = []
    for left, right, y in horizontal:
        group = next((g for g in groups if abs(g["left"] - left) <= 4 and abs(g["right"] - right) <= 4), None)
        if group is None:
            group = {"left": left, "right": right, "ys": []}
            groups.append(group)
        if not group["ys"] or y - group["ys"][-1] > 3:
            group["ys"].append(y)
    tables = []
    for group in groups:
        ys = group["ys"]
        if len(ys) < 3:
            continue
        top, bottom = ys[0], ys[-1]
        xs = []
        for x in range(group["left"], group["right"] + 1):
            dark_count = sum(pixels[x, y] < 190 for y in range(top, bottom + 1))
            if dark_count / max(1, bottom - top + 1) > .82 and (not xs or x - xs[-1] > 4):
                xs.append(x)
        if len(xs) < 3:
            continue
        point_x = lambda x: x * page_width / image.width
        point_y = lambda y: y * page_height / image.height
        rows = []
        for row_top, row_bottom in zip(ys, ys[1:]):
            row = []
            for left, right in zip(xs, xs[1:]):
                cell_words = [w for w in words if point_x(left) <= w["x"] + w["width"] / 2 < point_x(right)
                              and point_y(row_top) <= w["y"] + w["height"] / 2 < point_y(row_bottom)]
                row.append("\n".join(line["text"] for line in geometric_lines(cell_words)))
            rows.append(row)
        if any(any(cell for cell in row) for row in rows):
            tables.append({"rows": rows, "bbox": [point_x(xs[0]), point_y(top), point_x(xs[-1]), point_y(bottom)],
                           "method": "ocr_grid", "confidence": None})
    return tables


def infer_tables(words, page_width):
    """Conservative geometry-only candidates; never treated as reviewed tables."""
    bands = []
    normal_height = statistics.median([word["height"] for word in words if word["height"] >= 3] or [6])
    for word in sorted(words, key=lambda w: (w["y"], w["x"])):
        center = word["y"] + word["height"] / 2
        band = next((b for b in bands if abs(b["center"] - center) < max(3, normal_height * .6, word["height"] * .45)), None)
        if band is None:
            band = {"center": center, "words": []}
            bands.append(band)
        band["words"].append(word)
    candidates = []
    for band in bands:
        cells = []
        for word in sorted(band["words"], key=lambda w: w["x"]):
            if cells and word["x"] - cells[-1]["right"] < max(12, word["height"] * 1.5):
                cells[-1]["text"] += " " + word["text"]
                cells[-1]["right"] = word["x"] + word["width"]
            else:
                cells.append({"text": word["text"], "left": word["x"], "right": word["x"] + word["width"]})
        candidates.append({"cells": cells, "center": band["center"], "words": band["words"]})
    runs = []
    current = []
    for row in sorted(candidates, key=lambda r: r["center"]):
        aligned = current and len(row["cells"]) == len(current[-1]["cells"]) and all(
            abs(a["left"] - b["left"]) < max(8, page_width * .025)
            for a, b in zip(row["cells"], current[-1]["cells"])
        ) and row["center"] - current[-1]["center"] < 50
        if not aligned and current:
            if len(current) >= 3:
                runs.append(current)
            current = []
        if len(row["cells"]) >= 2:
            current.append(row)
    if len(current) >= 3:
        runs.append(current)
    tables = []
    for rows in runs:
        flat = [word for row in rows for word in row["words"]]
        tables.append({"rows": [[cell["text"] for cell in row["cells"]] for row in rows],
                       "bbox": [min(w["x"] for w in flat), min(w["y"] for w in flat),
                                max(w["x"] + w["width"] for w in flat), max(w["y"] + w["height"] for w in flat)],
                       "method": "ocr_geometry", "confidence": None})
    return tables


def extract_visual(source, args, evidence):
    from PIL import Image
    pages = []
    if source.suffix.lower() in IMAGE_EXTENSIONS:
        if args.ocr == "never":
            raise RuntimeError("Image input requires OCR; --ocr never cannot extract its text.")
        with Image.open(source) as image:
            for index in range(getattr(image, "n_frames", 1)):
                image.seek(index)
                pages.append(ocr_page(image.copy(), args, evidence, index + 1))
        return pages
    import pdfplumber
    import pypdfium2 as pdfium
    from pypdf import PdfReader
    with pdfplumber.open(source) as pdf:
        raster = pdfium.PdfDocument(str(source))
        reader = PdfReader(source)
        try:
            for index, page in enumerate(pdf.pages):
                text = page.extract_text() or ""
                compact = re.sub(r"\s", "", text)
                largest_image = max((i["width"] * i["height"] for i in page.images), default=0)
                likely_scan = len(compact) < 4 or (len(compact) < 60 and largest_image > page.width * page.height * .65)
                use_ocr = args.ocr == "always" or args.rotation or (args.ocr == "auto" and likely_scan)
                if args.ocr == "never" and likely_scan:
                    raise RuntimeError(f"PDF page {index + 1} has no usable text layer and OCR is disabled.")
                raster_page = raster[index]
                visible_size = raster_page.get_size()
                bitmap = raster_page.render(scale=300 / 72)
                try:
                    image = bitmap.to_pil().copy()
                finally:
                    bitmap.close()
                    raster_page.close()
                if use_ocr:
                    pages.append(ocr_page(image, args, evidence, index + 1, visible_size))
                    continue
                original = evidence / f"source-{index + 1}.png"
                image.save(original)
                lines = page.extract_text_lines(return_chars=False)
                tables = [{"rows": table.extract(), "bbox": list(table.bbox), "method": "pdf_lines", "confidence": None}
                          for table in page.find_tables()]
                pictures = []
                embedded = {item.name.rsplit(".", 1)[0]: item for item in reader.pages[index].images}
                for number, info in enumerate(page.images):
                    item = embedded.get(info["name"])
                    if item is None:
                        continue
                    asset_path = evidence / f"asset-{index + 1}-{number}.png"
                    item.image.save(asset_path)
                    pictures.append({"path": str(asset_path), "bbox": [info["x0"], info["top"], info["x1"], info["bottom"]]})
                pages.append({"number": index + 1, "width": page.width, "height": page.height, "text": text,
                              "lines": lines, "tables": tables, "images": pictures, "method": "text_layer",
                              "image": str(original), "rotation": 0})
        finally:
            raster.close()
    return pages


def extract_structured(source, args):
    extension = source.suffix.lower()
    if extension == ".xlsx":
        from openpyxl import load_workbook
        workbook = load_workbook(source, read_only=True, data_only=False)
        try:
            pages = []
            for sheet in workbook:
                rows = [["" if value is None else str(value) for value in row] for row in sheet.values]
                rows = [row for row in rows if any(row)]
                if rows:
                    pages.append({"number": len(pages) + 1, "width": 842, "height": 595,
                                  "text": "\n".join("\t".join(row) for row in rows), "lines": [], "images": [],
                                  "tables": [{"rows": rows, "bbox": [36, 36, 806, 559], "method": "native_cells"}],
                                  "method": "native_cells", "label": sheet.title})
            if not pages:
                raise RuntimeError("Workbook contains no non-empty worksheet data.")
            return pages
        finally:
            workbook.close()
    text = source.read_text(encoding=args.text_encoding)
    if not text.strip():
        raise RuntimeError("Input has no text.")
    page = {"number": 1, "width": 595.3, "height": 841.9, "text": text,
            "lines": [{"text": line, "top": number * 16, "bottom": number * 16 + 12}
                      for number, line in enumerate(text.splitlines())], "tables": [], "images": [], "method": "native_text"}
    if extension in {".csv", ".tsv"}:
        rows = list(csv.reader(io.StringIO(text), delimiter="\t" if extension == ".tsv" else ","))
        page["tables"] = [{"rows": rows, "bbox": [0, 0, 595, max(16, len(rows) * 16)], "method": "native_cells"}]
    return [page]


def page_nodes(page):
    nodes = []
    for table in page["tables"]:
        nodes.append((table["bbox"][1], "table", table))
    for line in page["lines"]:
        center = (line["top"] + line["bottom"]) / 2
        if not any(table["bbox"][1] <= center <= table["bbox"][3]
                   and table["bbox"][0] - 3 <= line.get("x0", table["bbox"][0])
                   and line.get("x1", table["bbox"][2]) <= table["bbox"][2] + 3 for table in page["tables"]):
            nodes.append((line["top"], "line", line))
    for image in page["images"]:
        nodes.append((image["bbox"][1], "image", image))
    return sorted(nodes, key=lambda n: n[0])


def configure_font(run, symbol=False):
    from docx.oxml.ns import qn
    from docx.shared import Pt
    run.font.name = "Wingdings" if symbol else "Arial"
    run.font.size = Pt(11)
    run._element.get_or_add_rPr().get_or_add_rFonts().set(qn("w:eastAsia"), "Wingdings" if symbol else "SimSun")


def add_text(paragraph, text):
    for segment in re.split(r"([\uf000-\uf0ff]+)", text):
        if segment:
            configure_font(paragraph.add_run(segment), bool(re.fullmatch(r"[\uf000-\uf0ff]+", segment)))


def write_docx(pages, output):
    from docx import Document
    from docx.enum.section import WD_SECTION_START
    from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
    from docx.shared import Pt
    document = Document()
    document.core_properties.author = ""
    document.core_properties.last_modified_by = ""
    document.styles["Normal"].paragraph_format.space_after = Pt(2)
    document.styles["Normal"].paragraph_format.line_spacing = 1.05
    for page_index, page in enumerate(pages):
        section = document.sections[0] if page_index == 0 else document.add_section(WD_SECTION_START.NEW_PAGE)
        # Small images still produce a readable document page, not a tiny canvas.
        section.page_width = Pt(max(360, page["width"]))
        section.page_height = Pt(max(480, page["height"]))
        section.left_margin = section.right_margin = Pt(36)
        section.top_margin = section.bottom_margin = Pt(36)
        if page.get("label"):
            add_text(document.add_paragraph(), page["label"])
        for _, kind, node in page_nodes(page):
            if kind == "line":
                add_text(document.add_paragraph(), node["text"])
            elif kind == "image":
                width = min(node["bbox"][2] - node["bbox"][0], section.page_width.pt - 72)
                document.add_paragraph().add_run().add_picture(node["path"], width=Pt(max(10, width)))
            else:
                rows = node["rows"]
                columns = max((len(row) for row in rows), default=0)
                if not columns:
                    continue
                table = document.add_table(rows=len(rows), cols=columns)
                table.style = "Table Grid"
                for row_index, row in enumerate(rows):
                    for column_index, value in enumerate(row):
                        cell = table.cell(row_index, column_index)
                        cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
                        add_text(cell.paragraphs[0], value or "")
                document.add_paragraph()
    document.save(output)
    reopened = Document(output)
    expected = []
    for page in pages:
        for table in page["tables"]:
            columns = max((len(row) for row in table["rows"]), default=0)
            expected.extend(re.sub(r"\s", "", value or "") for row in table["rows"]
                            for value in [*row, *[""] * (columns - len(row))])
    actual = [re.sub(r"\s", "", cell.text) for table in reopened.tables for row in table.rows for cell in row.cells]
    if expected != actual:
        raise RuntimeError("DOCX table cells differ from extracted source cells.")
    expected_counter = Counter(re.sub(r"\s", "", "".join(
        node["text"] for page in pages for _, kind, node in page_nodes(page) if kind == "line")))
    actual_counter = Counter(re.sub(r"\s", "", "".join(p.text for p in reopened.paragraphs)))
    for page in pages:
        if page.get("label"):
            actual_counter.subtract(Counter(re.sub(r"\s", "", page["label"])))
    if expected_counter != actual_counter:
        raise RuntimeError("DOCX paragraphs differ from extracted source text.")
    return {"table_count": len(reopened.tables), "table_cells": len(actual), "text_and_table_roundtrip": True}


def write_tables(pages, output, target):
    tables = [(page, index, table) for page in pages for index, table in enumerate(page["tables"], 1)]
    if not tables:
        raise RuntimeError("No table was reliably detected; no spreadsheet has been invented.")
    if target == "xlsx":
        from openpyxl import Workbook, load_workbook
        from openpyxl.styles import Alignment, Font
        workbook = Workbook()
        workbook.remove(workbook.active)
        expected = []
        for page, index, table in tables:
            sheet = workbook.create_sheet(f"Page{page['number']}-Table{index}")
            column_count = max(1, max((len(row) for row in table["rows"]), default=0))
            rows = [[value or "" for value in row] + [""] * (column_count - len(row))
                    for row in table["rows"]]
            for row_index, row in enumerate(rows, 1):
                for column_index, value in enumerate(row, 1):
                    text = value or ""
                    cell = sheet.cell(row_index, column_index, text)
                    cell.data_type = "s"
                    cell.alignment = Alignment(wrap_text=True, vertical="center")
                    if row_index == 1:
                        cell.font = Font(bold=True)
                expected.append([value or "" for value in row])
            sheet.freeze_panes = "A2"
            for column in sheet.columns:
                sheet.column_dimensions[column[0].column_letter].width = min(42, max(12, max(len(cell.value or "") for cell in column) + 2))
        workbook.save(output)
        reopened = load_workbook(output, read_only=True)
        actual = [[value or "" for value in row] for sheet in reopened for row in sheet.values]
        reopened.close()
        if actual != expected:
            raise RuntimeError("XLSX cell roundtrip failed.")
    else:
        rows = []
        for page, index, table in tables:
            if len(tables) > 1:
                rows.append([f"Page {page['number']} Table {index}"])
            rows.extend([[value or "" for value in row] for row in table["rows"]])
        with output.open("w", encoding="utf-8", newline="") as stream:
            csv.writer(stream).writerows(rows)
        with output.open(encoding="utf-8", newline="") as stream:
            if list(csv.reader(stream)) != rows:
                raise RuntimeError("CSV field roundtrip failed.")
    return {"table_count": len(tables), "table_roundtrip": True,
            "ocr_table_candidates": sum(table["method"].startswith("ocr_") for _, _, table in tables)}


def write_searchable(source, pages, output):
    from pypdf import PdfReader, PdfWriter
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont
    from reportlab.pdfgen.canvas import Canvas
    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    writer = PdfWriter()
    reader = PdfReader(source) if source.suffix.lower() == ".pdf" else None
    for page_index, page in enumerate(pages):
        stream = io.BytesIO()
        canvas = Canvas(stream, pagesize=(page["width"], page["height"]))
        if reader is None:
            canvas.drawImage(page["image"], 0, 0, width=page["width"], height=page["height"])
        if page["method"] == "ocr":
            for word in page["words"]:
                size = max(1, word["height"] * .85)
                measured = pdfmetrics.stringWidth(word["text"], "STSong-Light", size)
                text = canvas.beginText(word["x"], page["height"] - word["y"] - word["height"] * .85)
                text.setFont("STSong-Light", size)
                text.setTextRenderMode(3)
                if measured:
                    text.setHorizScale(100 * word["width"] / measured)
                text.textLine(word["text"])
                canvas.drawText(text)
        canvas.showPage()
        canvas.save()
        overlay = PdfReader(io.BytesIO(stream.getvalue())).pages[0]
        if reader:
            original = reader.pages[page_index]
            if page.get("rotation"):
                original.rotate(page["rotation"])
            if page["method"] == "ocr":
                # Map displayed OCR coordinates back to the page without rewriting its artwork.
                left = max(float(original.cropbox.left), float(original.mediabox.left))
                bottom = max(float(original.cropbox.bottom), float(original.mediabox.bottom))
                right = min(float(original.cropbox.right), float(original.mediabox.right))
                top = min(float(original.cropbox.top), float(original.mediabox.top))
                transforms = {0: (1, 0, 0, 1, left, bottom),
                              90: (0, 1, -1, 0, right, bottom),
                              180: (-1, 0, 0, -1, right, top),
                              270: (0, -1, 1, 0, left, top)}
                original.merge_transformed_page(overlay, transforms[original.rotation % 360])
            writer.add_page(original)
        else:
            writer.add_page(overlay)
    with output.open("wb") as stream:
        writer.write(stream)
    result = PdfReader(output)
    if len(result.pages) != len(pages):
        raise RuntimeError("Searchable PDF page count differs from source.")
    for original, converted in zip(pages, result.pages):
        actual = Counter(re.sub(r"\s", "", converted.extract_text() or ""))
        expected = Counter(re.sub(r"\s", "", original["text"]))
        if expected - actual:
            raise RuntimeError(f"Searchable PDF text roundtrip failed on page {original['number']}.")
    return {"pages": len(result.pages), "search_text_roundtrip": True,
            "signatures": "New file; original digital signature validity has not been asserted."}


def write_text(pages, output, target):
    content = "\n\n".join(page["text"] for page in pages)
    if target == "md":
        content = "\n\n".join(f"## Page {page['number']}\n\n{page['text']}" for page in pages)
    output.write_text(content, encoding="utf-8")
    if output.read_text(encoding="utf-8") != content or output.read_bytes().startswith(b"\xef\xbb\xbf"):
        raise RuntimeError("UTF-8 text roundtrip failed.")
    return {"characters": len(content), "utf8_without_bom": True}


def convert_one(source, args, output_dir, evidence):
    evidence.mkdir(parents=True, exist_ok=False)
    suffix = ".pdf" if args.format == "searchable-pdf" else "." + args.format
    desired_output = output_dir / (source.stem + suffix)
    output = evidence / ("converted" + suffix)
    before_hash = digest(source)
    report = {"source": str(source), "source_sha256": before_hash, "output": None,
              "requested_format": args.format, "status": "failed", "evidence": str(evidence),
              "content_review": "not_started", "visual_review": "not_started"}
    try:
        output_dir.mkdir(parents=True, exist_ok=True)
        extension = source.suffix.lower()
        native_word = extension in WORD_EXTENSIONS or (extension == ".txt" and args.format == "pdf")
        if native_word:
            if args.format not in {"doc", "docx", "pdf"}:
                raise RuntimeError("Native Word inputs support doc, docx, and pdf outputs only.")
            validation = office_convert(source, output, args.format, evidence, args.timeout)
            report.update({"backend": "word", "validation": validation, "ocr_pages": [],
                           "status": "needs_review", "content_review": "word_roundtrip_passed"})
        else:
            if extension in IMAGE_EXTENSIONS | {".pdf"}:
                pages = extract_visual(source, args, evidence)
            else:
                pages = extract_structured(source, args)
            dump_json(evidence / "extraction.json", pages)
            ocr_pages = [page["number"] for page in pages if page["method"] == "ocr"]
            if args.format in {"doc", "docx"}:
                intermediate = evidence / "editable.docx"
                validation = write_docx(pages, intermediate)
                office = office_convert(intermediate, output, args.format, evidence, args.timeout)
                validation["word"] = office
            elif args.format in {"txt", "md"}:
                validation = write_text(pages, output, args.format)
            elif args.format in {"xlsx", "csv"}:
                validation = write_tables(pages, output, args.format)
            elif args.format == "searchable-pdf":
                if extension not in IMAGE_EXTENSIONS | {".pdf"}:
                    raise RuntimeError("Searchable PDF requires PDF or document-image input.")
                validation = write_searchable(source, pages, output)
                validation["rendered_pages"] = render_pdf(output, evidence)
            else:
                raise RuntimeError("Use searchable-pdf for PDF/image inputs; ordinary pdf output is for Word inputs.")
            needs_visual = args.format in {"doc", "docx", "searchable-pdf"}
            report.update({"backend": "extraction_ocr", "source_pages": len(pages), "ocr_pages": ocr_pages,
                           "validation": validation, "status": "needs_review" if ocr_pages or needs_visual else "passed",
                           "content_review": "pending_ocr_review" if ocr_pages else "extracted_text_roundtrip_passed",
                           "visual_review": "pending" if needs_visual else "not_applicable"})
        if not output.is_file() or output.stat().st_size == 0:
            raise RuntimeError("The converter did not produce a non-empty output.")
        report["output_sha256"] = digest(output)
        report["output_bytes"] = output.stat().st_size
        if digest(source) != before_hash:
            raise RuntimeError("Source hash changed during conversion.")
        report["output"] = str(publish_unique(output, desired_output))
        output.unlink()
    except Exception as error:
        report.update({"status": "failed", "error": str(error)})
        if output.exists():
            # Retain failed new output as evidence, never publish it under the final name.
            quarantine = evidence / ("failed-output" + output.suffix)
            output.rename(quarantine)
            report["failed_output"] = str(quarantine)
    finally:
        report["source_unchanged"] = digest(source) == before_hash
        if not report["source_unchanged"]:
            report.update({"status": "failed", "error": "Source hash changed during conversion."})
        dump_json(evidence / "result.json", report)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("--format", choices=["doc", "docx", "txt", "md", "xlsx", "csv", "pdf", "searchable-pdf"], default="doc")
    parser.add_argument("--output-dir", type=Path)
    parser.add_argument("--recursive", action="store_true")
    parser.add_argument("--ocr", choices=["auto", "always", "never"], default="auto")
    parser.add_argument("--engine", choices=["auto", "windows", "tesseract"], default="auto")
    parser.add_argument("--language")
    parser.add_argument("--rotation", type=int, choices=[0, 90, 180, 270], default=0)
    parser.add_argument("--timeout", type=float, default=120)
    parser.add_argument("--text-encoding", default="utf-8-sig")
    args = parser.parse_args()
    if args.timeout <= 0:
        parser.error("--timeout must be positive")
    source = args.input.resolve()
    if not source.exists():
        parser.error("Input does not exist")
    base = source if source.is_dir() else source.parent
    output_dir = args.output_dir.resolve() if args.output_dir else base
    run_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + uuid.uuid4().hex[:8]
    evidence_root = output_dir / ".conversion-evidence" / run_id
    if source.is_file():
        inputs = [source]
        skipped = []
    else:
        all_files = source.rglob("*") if args.recursive else source.iterdir()
        snapshot = [path for path in all_files if path.is_file() and not any(
            part in IGNORED_DIRS or part.startswith(".skill-") for part in path.relative_to(source).parts
        ) and not path.name.startswith("~$") and not (
            args.output_dir and output_dir != source and output_dir in path.parents
        )]
        inputs = sorted(path for path in snapshot if path.suffix.lower() in SUPPORTED)
        skipped = [str(path) for path in snapshot if path.suffix.lower() not in SUPPORTED]
    if not inputs:
        parser.error("No supported input files found")
    results = []
    for index, item in enumerate(inputs, 1):
        if item.suffix.lower() not in SUPPORTED:
            parser.error(f"Unsupported input format: {item.suffix}")
        target_dir = output_dir / item.parent.relative_to(base) if args.recursive and source.is_dir() else output_dir
        print(json.dumps({"event": "converting", "file": str(item), "index": index, "total": len(inputs)}, ensure_ascii=False), flush=True)
        result = convert_one(item, args, target_dir, evidence_root / f"file-{index}")
        results.append(result)
        print(json.dumps({"event": "result", "source": str(item), "status": result["status"],
                          "output": result["output"], "error": result.get("error")}, ensure_ascii=False), flush=True)
    summary = {"schema_version": 1, "run_id": run_id, "requested_format": args.format,
               "totals": dict(Counter(result["status"] for result in results)), "skipped": skipped, "files": results}
    staged_report = evidence_root / "conversion-report.json"
    dump_json(staged_report, summary)
    report_path = publish_unique(staged_report, output_dir / "conversion-report.json")
    staged_report.unlink()
    print(json.dumps({"report": str(report_path), "totals": summary["totals"]}, ensure_ascii=False), flush=True)
    return 1 if any(result["status"] == "failed" for result in results) else 0


if __name__ == "__main__":
    raise SystemExit(main())
