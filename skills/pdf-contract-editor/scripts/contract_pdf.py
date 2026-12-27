"""Inspect and remove explicitly selected, isolated watermark XObject blocks.

Requires pypdf. This is not a general text editor or a signature validator.
All writes are exclusive new outputs; visual review is still required.
"""

import argparse
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import re
import sys

from pypdf import PdfReader, PdfWriter
from pypdf.errors import PdfReadError
from pypdf.generic import ContentStream, DictionaryObject, NameObject


class PdfEditError(ValueError):
    """The input cannot be edited under the requested constraints."""


def _digest(data):
    return hashlib.sha256(data).hexdigest()


def _resolve(value):
    return value.get_object() if hasattr(value, "get_object") else value


def _flags(reader):
    root = reader.root_object
    form = _resolve(root.get("/AcroForm", DictionaryObject()))
    fields = _resolve(form.get("/Fields", []))
    has_fields = bool(fields) or bool(form.get("/XFA"))
    signature = bool(root.get("/Perms")) or bool(form.get("/SigFlags", 0))
    pending, seen = list(fields), set()
    for page in reader.pages:
        for ref in _resolve(page.get("/Annots", [])):
            annotation = _resolve(ref)
            if annotation.get("/Subtype") == "/Widget":
                has_fields = True
                pending.append(annotation)
    while pending:
        field = _resolve(pending.pop())
        if id(field) in seen:
            continue
        seen.add(id(field))
        value = _resolve(field.get("/V", DictionaryObject()))
        signature |= field.get("/FT") == "/Sig"
        signature |= isinstance(value, dict) and ("/ByteRange" in value or value.get("/Type") == "/Sig")
        pending.extend(_resolve(field.get("/Kids", [])))
    return {"has_form_fields": has_fields, "has_signature_indicator": bool(signature)}


def _isolated(operations, resources):
    """Accept only q/Q-isolated transforms, graphics states and XObject calls."""
    depth, objects = 0, []
    xobjects = _resolve(resources.get("/XObject", DictionaryObject()))
    states = _resolve(resources.get("/ExtGState", DictionaryObject()))
    for operands, operator in operations:
        if operator in (b"BMC", b"BDC", b"EMC"):
            continue
        if operator == b"q" and not operands:
            depth += 1
        elif operator == b"Q" and not operands:
            depth -= 1
            if depth < 0:
                return False, "graphics-state underflow", objects
        elif depth <= 0:
            return False, "drawing or state change outside q/Q", objects
        elif operator == b"cm" and len(operands) == 6:
            continue
        elif operator == b"gs" and len(operands) == 1 and operands[0] in states:
            continue
        elif operator == b"Do" and len(operands) == 1:
            name = operands[0]
            if name not in xobjects or _resolve(xobjects[name]).get("/Subtype") not in ("/Form", "/Image"):
                return False, "unresolved or unsupported XObject", objects
            objects.append(str(name))
        else:
            return False, "unsupported operator inside watermark block", objects
    if depth or not objects:
        return False, "unbalanced q/Q or no XObject drawing", objects
    return True, "isolated marked XObject block; confirm its visual identity", objects


def _scan(page, page_number):
    content = page.get_contents()
    operations = list(content.operations) if content is not None else []
    resources = _resolve(page.get("/Resources", DictionaryObject()))
    properties = _resolve(resources.get("/Properties", DictionaryObject()))
    stack, blocks, graphics_depth = [], [], 0
    for index, (operands, operator) in enumerate(operations):
        if operator == b"q":
            graphics_depth += 1
        elif operator == b"Q":
            graphics_depth -= 1
            if graphics_depth < 0:
                raise PdfEditError(f"page {page_number}: unbalanced q/Q")
        if operator in (b"BMC", b"BDC"):
            expected = 1 if operator == b"BMC" else 2
            if len(operands) != expected:
                raise PdfEditError(f"page {page_number}: malformed marked-content operator")
            props = DictionaryObject()
            if operator == b"BDC":
                props = _resolve(operands[1])
                if isinstance(props, NameObject):
                    props = _resolve(properties.get(props, DictionaryObject()))
            is_watermark = (operator == b"BDC" and operands[0] == "/Artifact"
                            and isinstance(props, dict) and props.get("/Subtype") == "/Watermark")
            stack.append((index, is_watermark, props))
        elif operator == b"EMC":
            if operands or not stack:
                raise PdfEditError(f"page {page_number}: unmatched EMC")
            start, is_watermark, props = stack.pop()
            if is_watermark:
                eligible, reason, objects = _isolated(operations[start + 1:index], resources)
                if props.get("/Type") != "/Pagination":
                    eligible, reason = False, "watermark is not a Pagination artifact"
                blocks.append(dict(page=page_number, op_start=start, op_end=index,
                                   eligible=eligible, reason=reason, objects=objects))
    if stack or graphics_depth:
        raise PdfEditError(f"page {page_number}: unclosed marked content or q/Q")
    blocks.sort(key=lambda block: block["op_start"])
    for ordinal, block in enumerate(blocks, 1):
        block["id"] = f"{page_number}:{ordinal}"
        if any(other is not block and other["op_start"] < block["op_end"]
               and other["op_end"] > block["op_start"] for other in blocks):
            block.update(eligible=False, reason="overlapping watermark blocks")
    return operations, blocks


def inspect_pdf(source):
    """Return candidate IDs, structure checks and a source-version binding."""
    source = Path(source).resolve(strict=True)
    data = source.read_bytes()
    reader = PdfReader(BytesIO(data), strict=True)
    report = dict(source=str(source), source_sha256=_digest(data), encrypted=reader.is_encrypted,
                  pages=[], blocked_reasons=[], can_auto_remove=False)
    if reader.is_encrypted:
        report["blocked_reasons"].append("encrypted PDF; no password or decryption workflow is provided")
        return report
    report.update(_flags(reader))
    if report["has_signature_indicator"]:
        report["blocked_reasons"].append("signature indicator present; request an unsigned editable source")
    if report["has_form_fields"]:
        report["blocked_reasons"].append("interactive forms are outside this helper's static-PDF scope")
    report["page_count"] = len(reader.pages)
    eligible_count = 0
    for number, page in enumerate(reader.pages, 1):
        try:
            operations, blocks = _scan(page, number)
            eligible_count += sum(block["eligible"] for block in blocks)
            report["pages"].append(dict(page=number, operation_count=len(operations), candidates=blocks))
        except PdfEditError as error:
            report["pages"].append(dict(page=number, error=str(error), candidates=[]))
            report["blocked_reasons"].append(str(error))
    report["can_auto_remove"] = not report["blocked_reasons"] and eligible_count > 0
    return report


def remove_watermarks(source, output, *, source_sha256, selected, expected_count):
    """Write a new candidate; reject stale inputs and unsupported structures."""
    source = Path(source).resolve(strict=True)
    output = Path(output).resolve()
    if output == source or output.exists():
        raise PdfEditError("output must be a new path, never the source or an existing file")
    if not re.fullmatch(r"[0-9a-fA-F]{64}", source_sha256):
        raise PdfEditError("a complete inspection SHA-256 is required")
    if expected_count < 1 or len(selected) != expected_count or len(set(selected)) != expected_count:
        raise PdfEditError("selection must be unique, nonempty and match expected_count")
    data = source.read_bytes()
    if _digest(data) != source_sha256.lower():
        raise PdfEditError("source hash changed; inspect the current file again")
    reader = PdfReader(BytesIO(data), strict=True)
    if reader.is_encrypted:
        raise PdfEditError("encrypted PDFs are not supported")
    flags = _flags(reader)
    if any(flags.values()):
        raise PdfEditError("forms or signature indicators present; no automatic rewrite")
    scans = [_scan(page, number) for number, page in enumerate(reader.pages, 1)]
    available = {block["id"]: block for _, blocks in scans for block in blocks}
    for identity in selected:
        if identity not in available:
            raise PdfEditError(f"watermark selection not found: {identity}")
        if not available[identity]["eligible"]:
            raise PdfEditError(f"unsafe selection {identity}: {available[identity]['reason']}")
    writer = PdfWriter(clone_from=reader)
    expected_streams = []
    for index, page in enumerate(writer.pages):
        operations, blocks = scans[index]
        ranges = [(block["op_start"], block["op_end"]) for block in blocks if block["id"] in selected]
        if ranges:
            content = ContentStream(page.get_contents(), writer)
            cloned_operations = list(content.operations)
            if len(cloned_operations) != len(operations):
                raise PdfEditError("cloned content operation count changed")
            content.operations = [operation for position, operation in enumerate(cloned_operations)
                                  if not any(start <= position <= end for start, end in ranges)]
            page.replace_contents(content)
        content = page.get_contents()
        expected_streams.append(content.get_data() if content is not None else b"")
    buffer = BytesIO()
    writer.write(buffer)
    candidate = buffer.getvalue()
    reopened = PdfReader(BytesIO(candidate), strict=True)
    if len(reopened.pages) != len(expected_streams):
        raise PdfEditError("candidate page count changed")
    for page, expected in zip(reopened.pages, expected_streams):
        content = page.get_contents()
        if (content.get_data() if content is not None else b"") != expected:
            raise PdfEditError("candidate content differs from the planned operation removal")
    if _digest(source.read_bytes()) != source_sha256.lower():
        raise PdfEditError("source changed before publication; no output written")
    # Exclusive creation also protects against a competing creator after preflight.
    try:
        with output.open("xb") as handle:
            handle.write(candidate)
            handle.flush()
            os.fsync(handle.fileno())
    except FileExistsError as error:
        raise PdfEditError("output was created by another writer; nothing overwritten") from error
    except OSError as error:
        raise PdfEditError(f"output write failed; an incomplete file may remain at {output}: {error}") from error
    if _digest(output.read_bytes()) != _digest(candidate):
        raise PdfEditError("output read-back failed; do not use this candidate")
    return dict(output=str(output), source_sha256=source_sha256.lower(),
                output_sha256=_digest(candidate), removed_block_ids=list(selected),
                page_count=len(reopened.pages), requires_visual_review=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    inspect_command = commands.add_parser("inspect", help="read-only candidate inspection")
    inspect_command.add_argument("source", type=Path)
    remove = commands.add_parser("remove-watermark", help="remove explicitly confirmed blocks to a new PDF")
    remove.add_argument("source", type=Path)
    remove.add_argument("output", type=Path)
    remove.add_argument("--source-sha256", required=True)
    remove.add_argument("--select", nargs="+", required=True, help="inspection IDs, e.g. 1:1 2:1")
    remove.add_argument("--expected-count", type=int, required=True)
    args = parser.parse_args(argv)
    try:
        if args.command == "inspect":
            result = inspect_pdf(args.source)
        else:
            result = remove_watermarks(args.source, args.output, source_sha256=args.source_sha256,
                                       selected=args.select, expected_count=args.expected_count)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    except (PdfEditError, PdfReadError, OSError, ValueError, KeyError, TypeError, RecursionError) as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
