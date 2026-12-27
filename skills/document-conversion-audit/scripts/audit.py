"""Inspect existing Word conversion results without changing either input."""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
from difflib import SequenceMatcher
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sys
from types import SimpleNamespace
import unicodedata
import uuid


sys.dont_write_bytecode = True
SKILL_ROOT = Path(__file__).resolve().parents[1]
CONVERTER = SKILL_ROOT.parent / "ocr-file-converter" / "scripts" / "convert.py"
SOURCE_FORMATS = {".pdf", ".png", ".jpg", ".jpeg", ".tiff", ".tif", ".bmp", ".webp"}
MAX_FINDINGS = 200


def digest(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def save_json(path, value):
    with Path(path).open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(value, stream, ensure_ascii=False, indent=2)
        stream.write("\n")


def normalize(text):
    return "".join(char for char in unicodedata.normalize("NFC", text or "")
                   if not char.isspace() and unicodedata.category(char) != "Cc")


def load_engine():
    if not CONVERTER.is_file():
        raise RuntimeError("Paired ocr-file-converter/scripts/convert.py is missing.")
    spec = importlib.util.spec_from_file_location("document_audit_converter", CONVERTER)
    engine = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(engine)
    if not engine.OFFICE_SCRIPT.is_file():
        raise RuntimeError("Paired file-to-doc/scripts/office.ps1 is missing.")
    return engine


def preflight(source, converted, args):
    if not source.is_file() or not converted.is_file():
        raise ValueError("Both source and converted paths must be existing files.")
    if source.samefile(converted):
        raise ValueError("Source and converted must be distinct files.")
    if source.suffix.lower() not in SOURCE_FORMATS:
        raise ValueError("Original must be a supported PDF or document image.")
    if converted.suffix.lower() not in {".doc", ".docx"}:
        raise ValueError("Converted file must be DOC or DOCX.")
    if converted.suffix.lower() == ".doc":
        with converted.open("rb") as stream:
            if stream.read(8) != bytes.fromhex("d0cf11e0a1b11ae1"):
                raise ValueError("DOC lacks the Word 97-2003 OLE header; renaming a file is not conversion.")
    else:
        from docx import Document
        Document(converted)
    if source.suffix.lower() == ".pdf":
        from pypdf import PdfReader
        reader = PdfReader(source)
        if reader.is_encrypted:
            raise ValueError("Encrypted PDF is not supported by this audit entrypoint.")
        count = len(reader.pages)
    else:
        from PIL import Image
        with Image.open(source) as image:
            count = getattr(image, "n_frames", 1)
    if not 0 < count <= args.max_pages:
        raise ValueError(f"Original page count {count} is outside --max-pages {args.max_pages}.")


def extract_pdf(path, args, directory, engine, *, original, rendered=None):
    import pdfplumber
    import pypdfium2 as pdfium
    pages = []
    with pdfplumber.open(path) as document:
        if len(document.pages) > args.max_pages:
            raise ValueError("Rendered Word exceeds --max-pages; no truncated audit was produced.")
        raster = pdfium.PdfDocument(str(path))
        try:
            for index, full_page in enumerate(document.pages):
                media, crop = full_page.bbox, full_page.cropbox
                visible_box = (max(media[0], crop[0]), max(media[1], crop[1]),
                               min(media[2], crop[2]), min(media[3], crop[3]))
                if visible_box[0] >= visible_box[2] or visible_box[1] >= visible_box[3]:
                    raise ValueError(f"PDF page {index + 1} has no visible CropBox area.")
                page = full_page.crop(visible_box) if tuple(media) != visible_box else full_page
                text = page.extract_text() or ""
                compact = normalize(text)
                largest_image = max((i["width"] * i["height"] for i in page.images), default=0)
                scan_candidate = len(compact) < 4 or (
                    len(compact) < 60 and largest_image > page.width * page.height * .65)
                raster_page = raster[index]
                try:
                    visible_size = raster_page.get_size()
                    scale = 300 / 72 if original and (scan_candidate or args.ocr == "always" or args.rotation) else 2
                    if rendered and not original:
                        image_path = Path(rendered[index])
                        from PIL import Image
                        with Image.open(image_path) as saved:
                            image = saved.convert("RGB")
                    else:
                        bitmap = raster_page.render(scale=scale)
                        try:
                            image = bitmap.to_pil().convert("RGB")
                        finally:
                            bitmap.close()
                        image_path = directory / f"page-{index + 1}.png"
                        image.save(image_path)
                finally:
                    raster_page.close()
                blank = not compact and image.convert("L").getextrema()[0] >= 250
                use_ocr = original and not blank and (
                    args.ocr == "always" or args.rotation or (args.ocr == "auto" and scan_candidate))
                if original and not blank and scan_candidate and args.ocr == "never":
                    raise ValueError(f"Original page {index + 1} needs OCR but --ocr never was selected.")
                if use_ocr:
                    extracted = engine.ocr_page(image, args, directory, index + 1, visible_size)
                    extracted["crop_safe"] = True
                    pages.append(extracted)
                else:
                    crop_safe = (page.rotation == 0 and list(page.cropbox) == list(page.mediabox)
                                 and page.bbox[0] == 0 and page.bbox[1] == 0)
                    pages.append({
                        "number": index + 1, "width": visible_size[0], "height": visible_size[1],
                        "text": text, "lines": page.extract_text_lines(return_chars=False),
                        "tables": [{"rows": table.extract(), "bbox": list(table.bbox),
                                    "method": "pdf_lines", "confidence": None} for table in page.find_tables()],
                        "image": str(image_path), "method": "blank" if blank else "text_layer",
                        "crop_safe": crop_safe,
                    })
                image.close()
        finally:
            raster.close()
    return pages


def extract_original(path, args, directory, engine):
    directory.mkdir()
    if path.suffix.lower() == ".pdf":
        pages = extract_pdf(path, args, directory, engine, original=True)
    else:
        pages = engine.extract_visual(path, args, directory)
        for page in pages:
            page["crop_safe"] = True
    if not any(normalize(page["text"]) for page in pages):
        raise ValueError("Original has no readable text; image fidelity alone is outside this audit.")
    return pages


def native_tables(path):
    from docx import Document
    document = Document(path)
    tables = []
    for table in document.tables:
        merged = bool(table._tbl.xpath(".//w:gridSpan | .//w:vMerge"))
        tables.append({"rows": [[cell.text for cell in row.cells] for row in table.rows],
                       "method": "docx_cells", "merged_cells": merged})
    return tables


def make_stream(pages):
    chunks = []
    offset = 0
    for page in pages:
        value = normalize(page["text"])
        page["start"] = offset
        page["end"] = offset + len(value)
        offset += len(value)
        chunks.append(value)
    return "".join(chunks)


def locate(pages, start, end):
    found = []
    for page in pages:
        if page["start"] < end and page["end"] > start:
            found.append({"page": page["number"], "start": max(0, start - page["start"]),
                          "end": min(page["end"], end) - page["start"]})
    if not found and pages:
        page = next((p for p in pages if p["end"] > start), pages[-1])
        pos = max(0, min(start - page["start"], page["end"] - page["start"]))
        found = [{"page": page["number"], "start": pos, "end": pos}]
    return found


def critical_tokens(pages):
    values = Counter()
    for page in pages:
        for match in re.finditer(r"[A-Za-z0-9]+(?:[.,:/+_-][A-Za-z0-9]+)*%?", page["text"]):
            if any(char.isdigit() for char in match[0]):
                values[match[0]] += 1
    return values


def compare_content(source_pages, target_pages, limit):
    source = make_stream(source_pages)
    target = make_stream(target_pages)
    if max(len(source), len(target)) > limit:
        raise ValueError("Content exceeds --max-characters; no truncated comparison was produced.")
    matcher = SequenceMatcher(None, source, target, autojunk=True)
    findings = []
    omitted = 0
    mapping = defaultdict(Counter)
    for tag, a0, a1, b0, b1 in matcher.get_opcodes():
        if tag == "equal":
            for original in source_pages:
                left, right = max(a0, original["start"]), min(a1, original["end"])
                if left >= right:
                    continue
                t0, t1 = b0 + left - a0, b0 + right - a0
                for converted in target_pages:
                    overlap = min(t1, converted["end"]) - max(t0, converted["start"])
                    if overlap > 0:
                        mapping[original["number"]][converted["number"]] += overlap
            continue
        if len(findings) >= MAX_FINDINGS:
            omitted += 1
            continue
        findings.append({"kind": {"delete": "missing_text", "insert": "extra_text", "replace": "changed_text"}[tag],
                         "assurance": "ocr_candidate" if any(p["method"] == "ocr" for p in source_pages) else "extracted_text_difference",
                         "source_text": source[a0:a1][:240], "converted_text": target[b0:b1][:240],
                         "source": locate(source_pages, a0, a1), "converted": locate(target_pages, b0, b1)})
    before = critical_tokens(source_pages)
    after = critical_tokens(target_pages)
    fields = {"missing": dict(before - after), "extra": dict(after - before)}
    if source == target:
        # Identical normalized text means token changes came only from layout/normalization.
        fields = {"missing": {}, "extra": {}}
    page_map = [{"source_page": page["number"], "converted_pages": dict(sorted(mapping[page["number"]].items())),
                 "source_characters": page["end"] - page["start"],
                 "basis": "matching_text_blocks_not_semantic_page_identity"} for page in source_pages]
    return {"equal": source == target, "source_characters": len(source), "converted_characters": len(target),
            "findings": findings, "omitted_findings": omitted, "critical_fields": fields, "page_mapping": page_map}


def collect_tables(pages):
    return [{**table, "page": page["number"]} for page in pages for table in page.get("tables", [])]


def flatten_rows(tables):
    return [(tuple(normalize(str(cell or "")) for cell in row), table)
            for table in tables for row in table["rows"] if any(normalize(str(c or "")) for c in row)]


def compare_tables(source_tables, target_tables, max_findings=MAX_FINDINGS):
    before, after = flatten_rows(source_tables), flatten_rows(target_tables)
    if not before and not after:
        return {"status": "not_detected", "findings": [], "omitted_findings": 0}
    matcher = SequenceMatcher(None, [row for row, _ in before], [row for row, _ in after], autojunk=False)
    findings = []
    omitted = 0
    for tag, a0, a1, b0, b1 in matcher.get_opcodes():
        if tag == "equal":
            continue
        if len(findings) >= max_findings:
            omitted += 1
            continue
        findings.append({"kind": "table_cells_changed", "assurance": "structure_candidate",
                         "source_rows": [list(row) for row, _ in before[a0:a1]][:10],
                         "converted_rows": [list(row) for row, _ in after[b0:b1]][:10],
                         "source": [{"page": table.get("page"), "bbox": table.get("bbox")} for _, table in before[a0:a1]][:10],
                         "converted": [{"page": table.get("page"), "bbox": table.get("bbox")} for _, table in after[b0:b1]][:10]})
    return {"status": "differences_found" if findings or omitted else "detected_rows_equal",
            "source_tables": len(source_tables), "converted_tables": len(target_tables),
            "source_rows": len(before), "converted_rows": len(after),
            "findings": findings, "omitted_findings": omitted,
            "boundary": "Detected row/cell candidates only; split/merged tables and repeated headers require review."}


def assign_table_pages(tables, pages):
    for table in tables:
        needle = "".join(normalize(str(cell or "")) for row in table["rows"] for cell in row)
        table["page"] = next((p["number"] for p in pages if needle and needle in normalize(p["text"])), None)


def region_image(page, location, path):
    if not page.get("crop_safe"):
        return None
    bbox = location.get("bbox")
    if not bbox and location.get("end", 0) > location.get("start", 0):
        compact = normalize(page["text"])
        cursor = 0
        selected = []
        for line in page.get("lines", []):
            value = normalize(line["text"])
            offset = compact.find(value, cursor) if value else -1
            if offset < 0:
                continue
            cursor = offset + len(value)
            if offset < location["end"] and cursor > location["start"]:
                if all(key in line for key in ("x0", "top", "bottom")):
                    right = line.get("x1", max((w["x"] + w["width"] for w in line.get("words", [])), default=page["width"]))
                    selected.append([line["x0"], line["top"], right, line["bottom"]])
        if selected:
            bbox = [min(b[0] for b in selected), min(b[1] for b in selected),
                    max(b[2] for b in selected), max(b[3] for b in selected)]
    if not bbox:
        return None
    from PIL import Image
    with Image.open(page["image"]) as image:
        sx, sy = image.width / page["width"], image.height / page["height"]
        bounds = (max(0, int(bbox[0] * sx) - 12), max(0, int(bbox[1] * sy) - 12),
                  min(image.width, int(bbox[2] * sx) + 12), min(image.height, int(bbox[3] * sy) + 12))
        if bounds[2] <= bounds[0] or bounds[3] <= bounds[1]:
            return None
        image.crop(bounds).save(path)
    return str(path)


def attach_evidence(findings, source_pages, target_pages, directory):
    for number, finding in enumerate(findings, 1):
        for side, pages in (("source", source_pages), ("converted", target_pages)):
            used = set()
            for location in finding[side]:
                page = next((p for p in pages if p["number"] == location.get("page")), None)
                if page is None:
                    continue
                location["page_image"] = page["image"]
                if page["number"] not in used:
                    path = directory / f"finding-{number}-{side}-{page['number']}.png"
                    region = region_image(page, location, path)
                    if region:
                        location["region_image"] = region
                    used.add(page["number"])


def audit_pair(source, converted, args, directory, engine):
    directory.mkdir()
    result = {"source": str(source), "converted": str(converted), "status": "failed",
              "automated_status": "failed", "visual_review": "pending", "evidence": str(directory)}
    before = {}
    try:
        for label, path in (("source", source), ("converted", converted)):
            if path.is_file():
                before[label] = digest(path)
                result[label + "_sha256"] = before[label]
        preflight(source, converted, args)
        source_pages = extract_original(source, args, directory / "original", engine)
        target_dir = directory / "word"
        target_dir.mkdir()
        preview = target_dir / "rendered.pdf"
        office = engine.office_convert(converted, preview, "pdf", target_dir, args.timeout)
        target_args = SimpleNamespace(**vars(args))
        target_args.rotation = 0
        target_args.ocr = "never"
        target_pages = extract_pdf(preview, target_args, target_dir, engine, original=False,
                                   rendered=office["rendered_pages"])
        content = compare_content(source_pages, target_pages, args.max_characters)
        source_tables = collect_tables(source_pages)
        if converted.suffix.lower() == ".docx":
            target_tables = native_tables(converted)
            assign_table_pages(target_tables, target_pages)
        else:
            target_tables = collect_tables(target_pages)
        tables = compare_tables(source_tables, target_tables, MAX_FINDINGS - len(content["findings"]))
        findings = content["findings"] + tables["findings"]
        attach_evidence(findings, source_pages, target_pages, directory)
        ocr_pages = [p["number"] for p in source_pages if p["method"] == "ocr"]
        field_difference = bool(content["critical_fields"]["missing"] or content["critical_fields"]["extra"])
        differences = not content["equal"] or field_difference or tables["status"] == "differences_found"
        automated = "needs_review" if ocr_pages else ("differences_found" if differences else "passed")
        result.update({"automated_status": automated,
                       "status": "differences_found" if automated == "differences_found" else "needs_review",
                       "ocr_review": "pending" if ocr_pages else "not_used", "ocr_pages": ocr_pages,
                       "source_pages": len(source_pages), "converted_pages": len(target_pages),
                       "content": content, "tables": tables, "findings": findings,
                       "omitted_findings": content["omitted_findings"] + tables["omitted_findings"],
                       "editable_text_characters": len(normalize(office.get("text", ""))),
                       "word_evidence": office["audit"], "word_version": office.get("version"),
                       "pages": {"source": source_pages, "converted": target_pages},
                       "limitations": ["Visual review is pending; no final semantic or layout certification.",
                                       "Text/fields are extracted strings, not independently verified ground truth.",
                                       "Images, seals, handwriting, headers, footers, fields and complex tables require visual review."]})
        if any(t.get("merged_cells") for t in target_tables):
            result["limitations"].append("Merged target cells detected; row/cell comparison is only a candidate.")
    except Exception as error:
        result["error"] = f"{type(error).__name__}: {error}"
    finally:
        unchanged = {}
        for label, expected in before.items():
            path = source if label == "source" else converted
            try:
                unchanged[label] = path.is_file() and digest(path) == expected
            except OSError:
                unchanged[label] = False
        result["inputs_unchanged"] = unchanged
        if before and not all(unchanged.values()):
            result.update({"status": "failed", "automated_status": "failed", "error": "An input changed during audit."})
        save_json(directory / "result.json", result)
    return result


def read_pairs(args):
    if args.pairs:
        if args.source or args.converted:
            raise ValueError("Use positional paths or --pairs, not both.")
        manifest = args.pairs.resolve()
        data = json.loads(manifest.read_text(encoding="utf-8-sig"))
        entries = data.get("pairs") if isinstance(data, dict) else None
        if not isinstance(entries, list) or not entries:
            raise ValueError("Pair manifest must contain a nonempty pairs list.")
        pairs = []
        for entry in entries:
            if not isinstance(entry, dict) or set(entry) != {"source", "converted"}:
                raise ValueError("Each pair must have exactly source and converted fields.")
            if not all(isinstance(value, str) and value.strip() for value in entry.values()):
                raise ValueError("Pair paths must be nonempty strings.")
            pairs.append(tuple((manifest.parent / entry[key]).resolve() for key in ("source", "converted")))
        default_output = manifest.parent / "audit-reports"
    else:
        if not args.source or not args.converted:
            raise ValueError("Provide source converted, or --pairs pairs.json.")
        pairs = [(args.source.resolve(), args.converted.resolve())]
        default_output = pairs[0][1].parent / "audit-reports"
    canonical = [(str(a).casefold(), str(b).casefold()) for a, b in pairs]
    if len(set(canonical)) != len(canonical):
        raise ValueError("Pair manifest contains duplicate paths.")
    return pairs, args.output_dir.resolve() if args.output_dir else default_output


def markdown_report(report):
    lines = ["# Document Conversion Audit", "", f"Run: {report['run_id']}",
             "", "Automated comparisons are not final visual or semantic approval.", ""]
    for index, pair in enumerate(report["pairs"], 1):
        lines += [f"## Pair {index}: {pair['status']}", "", f"Source: {pair['source']}",
                  f"Converted: {pair['converted']}", f"Visual review: {pair['visual_review']}", ""]
        if "error" in pair:
            lines += [f"Error: {pair['error']}", ""]
            continue
        lines += [f"Pages: {pair['source_pages']} source, {pair['converted_pages']} converted (reflow is allowed).",
                  f"Automated: {pair['automated_status']}; OCR pages: {pair['ocr_pages']}",
                  "", "### Critical fields", "", json.dumps(pair['content']['critical_fields'], ensure_ascii=False),
                  "", "### Findings", ""]
        if not pair["findings"]:
            lines += ["No differences found by the listed automated checks; visual review remains pending.", ""]
        for number, finding in enumerate(pair["findings"], 1):
            lines += [f"{number}. {finding['kind']} ({finding['assurance']})",
                      "    " + json.dumps(finding, ensure_ascii=False)]
        lines += ["", "### Page evidence", ""]
        for side in ("source", "converted"):
            for page in pair["pages"][side]:
                lines.append(f"- {side} page {page['number']}: {page['image']}")
        lines += ["", "Limitations: " + " ".join(pair["limitations"]), ""]
    return "\n".join(lines) + "\n"


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, nargs="?")
    parser.add_argument("converted", type=Path, nargs="?")
    parser.add_argument("--pairs", type=Path)
    parser.add_argument("--output-dir", type=Path)
    parser.add_argument("--ocr", choices=["auto", "always", "never"], default="auto")
    parser.add_argument("--engine", choices=["auto", "windows", "tesseract"], default="auto")
    parser.add_argument("--language")
    parser.add_argument("--rotation", type=int, choices=[0, 90, 180, 270], default=0)
    parser.add_argument("--timeout", type=float, default=120)
    parser.add_argument("--max-pages", type=int, default=100)
    parser.add_argument("--max-characters", type=int, default=80000)
    args = parser.parse_args(argv)
    if min(args.timeout, args.max_pages, args.max_characters) <= 0:
        parser.error("Timeout and limits must be positive.")
    try:
        pairs, output = read_pairs(args)
        engine = load_engine()
    except (ValueError, OSError, RuntimeError) as error:
        parser.error(str(error))
    output.mkdir(parents=True, exist_ok=True)
    run_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + uuid.uuid4().hex
    directory = output / run_id
    directory.mkdir(exist_ok=False)
    dependencies = {str(path): digest(path) for path in (CONVERTER, engine.OFFICE_SCRIPT,
                    CONVERTER.parent / "windows_ocr.ps1") if path.is_file()}
    report = {"schema_version": 1, "run_id": run_id, "script_sha256": digest(__file__),
              "dependencies_sha256": dependencies, "pairs": []}
    for index, (source, converted) in enumerate(pairs, 1):
        result = audit_pair(source, converted, args, directory / f"pair-{index}", engine)
        report["pairs"].append(result)
        print(json.dumps({"pair": index, "status": result["status"], "error": result.get("error")}, ensure_ascii=False), flush=True)
    report["dependencies_unchanged"] = all(Path(path).is_file() and digest(path) == value for path, value in dependencies.items())
    report["totals"] = dict(Counter(pair["status"] for pair in report["pairs"]))
    report["status"] = ("failed" if not report["dependencies_unchanged"] or report["totals"].get("failed")
                        else "differences_found" if report["totals"].get("differences_found") else "needs_review")
    report_path = directory / "audit-report.json"
    save_json(report_path, report)
    with (directory / "audit-report.md").open("x", encoding="utf-8", newline="\n") as stream:
        stream.write(markdown_report(report))
    print(json.dumps({"report": str(report_path), "status": report["status"], "totals": report["totals"]}, ensure_ascii=False))
    return {"failed": 2, "differences_found": 1, "needs_review": 0}[report["status"]]


if __name__ == "__main__":
    raise SystemExit(main())
