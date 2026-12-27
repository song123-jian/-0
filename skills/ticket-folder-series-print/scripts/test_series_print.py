"""Regression tests for planning, ledger safety, and queue semantics."""
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from PIL import Image, ImageDraw

import series_print as series


class SeriesTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.helper = series.load_helper(Path(
            r"C:\Users\宋建建\.codex\skills\a5-folder-ticket-print\scripts\batch_print_a5.py"
        ))

    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="a5-series-tests-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.folders = [self.root / "rail", self.root / "regular"]
        for folder in self.folders:
            folder.mkdir()
        self.pdf(self.folders[0] / "00000000000000000001.pdf")
        self.pdf(self.folders[1] / "invoice.pdf")
        (self.folders[1] / "invoice-copy.pdf").write_bytes((self.folders[1] / "invoice.pdf").read_bytes())
        (self.folders[1] / "archive.zip").write_bytes(b"not opened")
        self.printer = "Offline test printer"
        self.ledger = series.Ledger(self.root / "state")
        self.plan = series.make_plan(self.folders, self.printer, self.helper)

    @staticmethod
    def pdf(path):
        with Image.new("RGB", (56, 32), "white") as image:
            ImageDraw.Draw(image).rectangle((5, 6, 48, 20), fill="black")
            image.save(path, format="PDF", resolution=120)

    def ready(self, jobs=None):
        return {"printer": self.printer, "status": "Normal", "jobs": jobs or []}

    def receipt(self, expected, observed=True):
        rows = []
        for index, row in enumerate(expected, 1):
            rows.append({"copy": row["copy"], "document": row["document"], "file": row["file"],
                         "page": row["page"], "rail": False, "submitted": True,
                         "queue_observed": observed, "job_ids": [index] if observed else [],
                         "metrics": {"paper": "A5"}, "error": None})
        return {"success": True, "printer": self.printer, "expected_jobs": len(expected),
                "submitted_jobs": len(expected), "jobs_observed_in_queue": len(expected) if observed else 0,
                "queue_before_count": 0, "queue_remaining_with_prefix": 0, "printer_status": "Normal",
                "wps_before": [], "wps_after": [], "fatal_error": None, "process_exit_code": 0,
                "results": rows}

    def test_plan_counts_hash_duplicates_and_ignores_nested_pdf(self):
        (self.folders[1] / "subdir").mkdir()
        (self.folders[1] / "subdir" / "outside.pdf").write_bytes(b"not in scope")
        self.plan = series.make_plan(self.folders, self.printer, self.helper)
        totals = self.plan["totals"]
        self.assertEqual(totals, {"pdf_count": 3, "zip_excluded_count": 1, "rail_count": 1,
                                  "regular_count": 2, "source_pages": 3, "expected_jobs": 4})
        duplicate_groups = [group for item in self.plan["folders"] for group in item["duplicate_groups"]]
        self.assertTrue(any(set(group) == {"invoice.pdf", "invoice-copy.pdf"} for group in duplicate_groups))
        other = series.make_plan(self.folders[::-1], self.printer.upper(), self.helper)
        self.assertEqual(self.plan["plan_id"], other["plan_id"])

    def test_duplicate_folder_and_changed_source_are_blocked(self):
        with self.assertRaisesRegex(series.SeriesError, "重复"):
            series.make_plan(self.folders + [self.folders[0]], self.printer, self.helper)
        (self.folders[0] / "00000000000000000001.pdf").write_bytes(b"changed")
        with self.assertRaisesRegex(series.SeriesError, "变化"):
            series.prepare_batch(self.plan, self.root / "staging", self.helper, "run")

    def test_claim_is_atomic_and_repeated_plan_requires_opt_in(self):
        def claim(_):
            try:
                return self.ledger.claim(self.plan)["run_id"]
            except series.SeriesError:
                return None

        with ThreadPoolExecutor(max_workers=2) as pool:
            winners = [value for value in pool.map(claim, range(2)) if value]
        self.assertEqual(len(winners), 1)
        with self.assertRaisesRegex(series.SeriesError, "进行中的任务"):
            self.ledger.claim(self.plan)
        self.ledger.update(winners[0], state="queue_drained")
        with self.assertRaisesRegex(series.SeriesError, "已有记录"):
            self.ledger.claim(self.plan)
        allowed = self.ledger.claim(self.plan, allow_reprint=True)
        self.assertNotEqual(allowed["run_id"], winners[0])

    def test_missing_receipt_does_not_reprint_when_queue_is_empty(self):
        def missing(*_):
            raise RuntimeError("missing receipt")

        with patch.object(series, "probe_queue", return_value=self.ready()), \
             patch.object(series, "submit", side_effect=missing) as native:
            result = series.execute_batch(self.plan, self.helper, self.ledger, wait_seconds=1)
            self.assertEqual(result["state"], "unconfirmed")
            self.assertIsNone(result["counts"]["submitted_jobs"])
            with self.assertRaises(series.SeriesError):
                series.execute_batch(self.plan, self.helper, self.ledger, wait_seconds=1)
            self.assertEqual(native.call_count, 1)

    def test_missing_observation_is_not_completed(self):
        expected = [{"document": "a", "file": "a.pdf", "page": 1, "copy": 1}]
        receipt = self.receipt(expected, observed=False)
        with patch.object(series, "probe_queue", return_value=self.ready()):
            result = series.verify_queue(self.printer, expected, receipt, 0)
        self.assertEqual(result["state"], "unconfirmed")
        self.assertEqual(result["counts"]["queue_drained_jobs"], 0)

    def test_queue_probe_error_is_not_empty(self):
        expected = [{"document": "a", "file": "a.pdf", "page": 1, "copy": 1}]
        with patch.object(series, "probe_queue", side_effect=series.SeriesError("probe failed")):
            result = series.verify_queue(self.printer, expected, self.receipt(expected), 0)
        self.assertEqual(result["state"], "unconfirmed")
        self.assertEqual(result["counts"]["queue_drained_jobs"], 0)

    def test_unsuccessful_receipt_is_not_completed_even_when_counts_match(self):
        expected = [{"document": "a", "file": "a.pdf", "page": 1, "copy": 1}]
        receipt = self.receipt(expected)
        receipt.update(success=False, fatal_error="driver reported failure")
        with patch.object(series, "probe_queue", return_value=self.ready()):
            result = series.verify_queue(self.printer, expected, receipt, 0)
        self.assertEqual(result["state"], "unconfirmed")
        self.assertEqual(result["counts"]["queue_drained_jobs"], 0)

    def test_complete_batch_records_summary_and_reprint_is_explicit(self):
        def submit(_helper, _printer, manifest, _staging, expected):
            self.assertEqual(manifest["expected_jobs"], 4)
            self.assertEqual(len(expected), 4)
            return self.receipt(expected)

        with patch.object(series, "probe_queue", return_value=self.ready()), \
             patch.object(series, "submit", side_effect=submit) as native:
            first = series.execute_batch(self.plan, self.helper, self.ledger, wait_seconds=1)
            self.assertEqual(first["state"], "queue_drained")
            self.assertEqual(first["counts"]["queue_drained_jobs"], 4)
            self.assertFalse(first["physical_output_verified"])
            path = self.ledger.runs / first["run_id"] / "summary.md"
            self.assertIn("Expected jobs: 4", path.read_text(encoding="utf-8"))
            with self.assertRaises(series.SeriesError):
                series.execute_batch(self.plan, self.helper, self.ledger, wait_seconds=1)
            second = series.execute_batch(self.plan, self.helper, self.ledger,
                                          allow_reprint=True, wait_seconds=1)
            self.assertEqual(second["state"], "queue_drained")
            self.assertEqual(native.call_count, 2)

    def test_partial_submission_stays_unconfirmed_and_is_not_resumed(self):
        def partial(_helper, _printer, _manifest, _staging, expected):
            receipt = self.receipt(expected[:1])
            receipt.update(success=False, submitted_jobs=1, fatal_error="driver failed")
            return receipt

        with patch.object(series, "probe_queue", return_value=self.ready()), \
             patch.object(series, "submit", side_effect=partial) as native:
            result = series.execute_batch(self.plan, self.helper, self.ledger, wait_seconds=1)
            self.assertEqual(result["state"], "unconfirmed")
            with self.assertRaises(series.SeriesError):
                series.execute_batch(self.plan, self.helper, self.ledger, wait_seconds=1)
            self.assertEqual(native.call_count, 1)


if __name__ == "__main__":
    unittest.main()
