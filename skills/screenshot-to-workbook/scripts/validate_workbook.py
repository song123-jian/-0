#!/usr/bin/env python3
"""Inspect an XLSX workbook and emit machine-readable structural evidence."""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import zipfile
from collections import Counter
from pathlib import Path

from openpyxl import load_workbook


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def cell_text(value: object) -> str:
    return "" if value is None else str(value)


def table_headers(table: object) -> list[str]:
    return [str(column.name) for column in table.tableColumns]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path)
    parser.add_argument("--json-out", type=Path)
    parser.add_argument("--fail-on-duplicates", action="store_true")
    parser.add_argument("--forbid-formulas", action="store_true")
    parser.add_argument("--forbid-external-links", action="store_true")
    args = parser.parse_args()

    path = args.path.expanduser().resolve()
    errors: list[str] = []
    warnings: list[str] = []
    result: dict[str, object] = {
        "path": str(path),
        "exists": path.exists(),
        "sha256": sha256(path) if path.is_file() else None,
        "zip_integrity": "not_checked",
        "sheets": [],
        "errors": errors,
        "warnings": warnings,
    }

    if not path.is_file():
        errors.append(f"file not found: {path}")
    elif path.suffix.lower() != ".xlsx":
        warnings.append(f"extension is not .xlsx: {path.suffix}")
    else:
        try:
            with zipfile.ZipFile(path) as archive:
                bad_member = archive.testzip()
            if bad_member is None:
                result["zip_integrity"] = "PASS"
            else:
                result["zip_integrity"] = "FAIL"
                errors.append(f"corrupt ZIP member: {bad_member}")
        except (OSError, zipfile.BadZipFile) as exc:
            result["zip_integrity"] = "FAIL"
            errors.append(f"cannot inspect XLSX ZIP: {exc}")

    workbook = None
    if not errors:
        try:
            workbook = load_workbook(path, data_only=False, read_only=False)
        except Exception as exc:  # openpyxl exposes several format-specific errors
            errors.append(f"openpyxl cannot load workbook: {exc}")

    if workbook is not None:
        table_names: list[str] = []
        external_links = len(getattr(workbook, "_external_links", []))
        formula_count = 0
        duplicate_rows_total = 0
        for worksheet in workbook.worksheets:
            headers = [cell_text(worksheet.cell(1, column).value) for column in range(1, worksheet.max_column + 1)]
            header_counts = Counter(headers)
            duplicate_headers = sorted(name for name, count in header_counts.items() if name and count > 1)
            rows = [
                tuple(cell_text(worksheet.cell(row, column).value) for column in range(1, worksheet.max_column + 1))
                for row in range(2, worksheet.max_row + 1)
            ]
            duplicate_rows = len(rows) - len(set(rows))
            duplicate_rows_total += duplicate_rows
            formulas = [
                cell.coordinate
                for row in worksheet.iter_rows()
                for cell in row
                if isinstance(cell.value, str) and cell.value.startswith("=")
            ]
            formula_count += len(formulas)

            tables = []
            for table in worksheet.tables.values():
                name = str(table.displayName)
                table_names.append(name)
                table_filter = getattr(getattr(table, "autoFilter", None), "ref", None)
                tables.append(
                    {
                        "name": name,
                        "ref": str(table.ref),
                        "headers": table_headers(table),
                        "duplicate_headers": sorted(
                            header
                            for header, count in Counter(table_headers(table)).items()
                            if header and count > 1
                        ),
                        "filter_ref": table_filter,
                    }
                )

            worksheet_filter = worksheet.auto_filter.ref
            filter_overlap = bool(
                worksheet_filter
                and any(
                    worksheet_filter == table["ref"] or worksheet_filter == table["filter_ref"]
                    for table in tables
                )
            )
            if duplicate_headers:
                errors.append(f"{worksheet.title}: duplicate worksheet headers: {duplicate_headers}")
            if any(table["duplicate_headers"] for table in tables):
                errors.append(f"{worksheet.title}: duplicate table headers")
            if filter_overlap:
                errors.append(f"{worksheet.title}: worksheet and table filters overlap")

            blanks = {
                headers[column - 1] or f"column_{column}": sum(
                    not cell_text(worksheet.cell(row, column).value).strip()
                    for row in range(2, worksheet.max_row + 1)
                )
                for column in range(1, worksheet.max_column + 1)
            }
            result["sheets"].append(
                {
                    "title": worksheet.title,
                    "rows_including_header": worksheet.max_row,
                    "columns": worksheet.max_column,
                    "headers": headers,
                    "blank_data_cells_by_column": blanks,
                    "duplicate_rows": duplicate_rows,
                    "formulas": formulas,
                    "tables": tables,
                    "worksheet_filter_ref": worksheet_filter,
                    "freeze_panes": str(worksheet.freeze_panes) if worksheet.freeze_panes else None,
                    "print_area": str(worksheet.print_area) if worksheet.print_area else None,
                    "orientation": worksheet.page_setup.orientation,
                }
            )

        duplicate_table_names = sorted(name for name, count in Counter(table_names).items() if count > 1)
        if duplicate_table_names:
            errors.append(f"duplicate table names: {duplicate_table_names}")
        if args.fail_on_duplicates and duplicate_rows_total:
            errors.append(f"duplicate data rows: {duplicate_rows_total}")
        if args.forbid_formulas and formula_count:
            errors.append(f"formulas present: {formula_count}")
        if args.forbid_external_links and external_links:
            errors.append(f"external links present: {external_links}")
        result["external_links"] = external_links
        result["formula_count"] = formula_count
        result["duplicate_rows_total"] = duplicate_rows_total

    result["status"] = "PASS" if not errors else "FAIL"
    rendered = json.dumps(result, ensure_ascii=False, indent=2)
    print(rendered)
    if args.json_out:
        args.json_out.expanduser().resolve().write_text(rendered + "\n", encoding="utf-8", newline="\n")
    return 0 if not errors else 1


if __name__ == "__main__":
    raise SystemExit(main())
