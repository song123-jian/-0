"""Focused pure-logic regression checks; actual Office/OCR tests are separate."""

import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest

import audit


def pages(*texts, method="text_layer"):
    return [{"number": index, "text": text, "method": method} for index, text in enumerate(texts, 1)]


class ComparisonTests(unittest.TestCase):
    def compare(self, original, converted):
        return audit.compare_content(original, converted, 80000)

    def test_reflow_is_not_missing_content(self):
        result = self.compare(pages("First page 000123", "Second page 12.34"),
                              pages("First page 000123\nSecond page 12.34"))
        self.assertTrue(result["equal"])
        self.assertEqual(result["findings"], [])
        self.assertEqual(set(result["page_mapping"][1]["converted_pages"]), {1})

    def test_punctuation_leading_zeros_and_case_are_not_erased(self):
        result = self.compare(pages("Amount 12.34 ID 000123 Model Ax-007"),
                              pages("Amount 1234 ID 123 Model AX-007"))
        self.assertFalse(result["equal"])
        self.assertIn("12.34", result["critical_fields"]["missing"])
        self.assertIn("000123", result["critical_fields"]["missing"])
        self.assertIn("Ax-007", result["critical_fields"]["missing"])

    def test_missing_page_and_reading_order(self):
        missing = self.compare(pages("Alpha", "Beta"), pages("Alpha"))
        self.assertFalse(missing["equal"])
        self.assertEqual(missing["findings"][0]["source"][0]["page"], 2)
        self.assertFalse(self.compare(pages("Alpha Beta"), pages("Beta Alpha"))["equal"])

    def test_ocr_assurance_is_not_ground_truth(self):
        result = self.compare(pages("Amount 12.34", method="ocr"), pages("Amount 12.35"))
        self.assertEqual(result["findings"][0]["assurance"], "ocr_candidate")

    def test_unicode_and_layout_whitespace(self):
        result = self.compare(pages("\u4e2d\u6587\ncafe\u0301\t0007"), pages("\u4e2d \u6587 caf\u00e9 0007"))
        self.assertTrue(result["equal"])
        self.assertEqual(audit.normalize("A\x07B\r"), "AB")

    def test_wrapped_identifier_is_not_a_field_difference(self):
        result = self.compare(pages("Model: AX-\n007"), pages("Model: AX-007"))
        self.assertTrue(result["equal"])
        self.assertEqual(result["critical_fields"]["missing"], {})
        self.assertEqual(result["critical_fields"]["extra"], {})

    def test_table_boundary_change_with_equal_flat_text(self):
        source = [{"rows": [["AB", "C"]], "page": 1}]
        converted = [{"rows": [["A", "BC"]], "page": 1}]
        result = audit.compare_tables(source, converted)
        self.assertEqual(result["status"], "differences_found")
        self.assertEqual(result["findings"][0]["assurance"], "structure_candidate")

    def test_split_tables_do_not_require_equal_table_counts(self):
        source = [{"rows": [["A", "B"]]}, {"rows": [["C", "D"]]}]
        target = [{"rows": [["A", "B"], ["C", "D"]]}]
        self.assertEqual(audit.compare_tables(source, target)["status"], "detected_rows_equal")

    def test_findings_limit_preserves_difference_state(self):
        result = audit.compare_tables([{"rows": [["old"]]}], [{"rows": [["new"]]}], 0)
        self.assertEqual(result["status"], "differences_found")
        self.assertEqual(result["omitted_findings"], 1)

    def test_limits_do_not_silently_truncate(self):
        with self.assertRaisesRegex(ValueError, "max-characters"):
            audit.compare_content(pages("a" * 10), pages("a" * 10), 5)

    def test_duplicate_manifest_and_relative_paths(self):
        with tempfile.TemporaryDirectory() as directory:
            manifest = Path(directory) / "pairs.json"
            entry = {"source": "source.pdf", "converted": "target.docx"}
            manifest.write_text(json.dumps({"pairs": [entry]}), encoding="utf-8")
            args = SimpleNamespace(pairs=manifest, source=None, converted=None, output_dir=None)
            pairs, _ = audit.read_pairs(args)
            self.assertEqual(pairs[0][0], Path(directory) / "source.pdf")
            manifest.write_text(json.dumps({"pairs": [entry, entry]}), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "duplicate"):
                audit.read_pairs(args)


if __name__ == "__main__":
    unittest.main(verbosity=2)
